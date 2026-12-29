import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import code, { definitionsOf, hide, languageOf, marksOf, placeOf } from "../server/tools/code.mjs";
import { toolBench } from "./helpers.mjs";

const packs = [code];
const bench = (t, files) => toolBench(t, files, { packs });

// ------------------------------------------------------------- outline

/** One short file per language, and the symbols that must be found, as "line name". */
const SAMPLES = {
  "a.js": [
    "// function no() {}\nconst text = `function no2() {}`;\nexport class App extends Base {\n  #count = 0;\n  constructor({ a, b }) {\n    if (a) { b(); }\n  }\n  static async load(path) { return path; }\n  get size() { return 1; }\n  functionAt(at) { return at; }\n}\nexport const add = (a, b) => a + b;\nexport default function main() {\n  function inner() {}\n}\nmodule.exports.old = function () {};\nconst options = {\n  functions: [],\n};\n",
    "3 App, 5 constructor, 8 load, 9 size, 10 functionAt, 12 add, 13 main, 16 old",
  ],
  "a.ts": [
    "export interface User { name: string }\ntype Id = string | number;\nexport enum Color { Red }\nabstract class Repo<T> {\n  protected abstract find(id: Id): Promise<T>;\n  async save(item: T): Promise<{ ok: boolean }> {\n    return { ok: true };\n  }\n}\nexport async function* walk<T>(from: T): AsyncGenerator<T> {}\nexport const VERSION = 1;\n",
    "1 User, 2 Id, 3 Color, 4 Repo, 6 save, 10 walk, 11 VERSION",
  ],
  "a.py": [
    '"""def no(): pass"""\nLIMIT = 5\n\nclass Shop(Base):\n    @property\n    def name(self):\n        return "def no2():"\n\n    async def buy(\n        self,\n        item: str,\n    ) -> None:\n        pass\n\ndef main(): pass\n',
    "2 LIMIT, 4 Shop, 6 name, 9 buy, 15 main",
  ],
  "a.go": [
    "package main\n\ntype Server struct {\n\tport int\n}\n\nfunc (s *Server) Start(ctx context.Context) error {\n\treturn nil\n}\n\nfunc main() {}\n\nconst Limit = 3\n",
    "3 Server, 7 Start, 11 main, 13 Limit",
  ],
  "a.rs": [
    "pub struct Point { x: i32 }\n\nimpl<'a> Shape for Point {\n    fn area(&self) -> f64 { 0.0 }\n}\n\npub(crate) async fn run<'a>(name: &'a str) -> Result<(), Error>\nwhere\n    Error: Send,\n{\n    let c = '\"';\n}\n\nmacro_rules! say { () => {} }\npub const MAX: u8 = 1;\n",
    "1 Point, 3 <'a> Shape for Point, 4 area, 7 run, 14 say, 15 MAX",
  ],
  "A.java": [
    "package a;\n\n@Service\npublic class Shop extends Base {\n    private final int count = make(1);\n\n    @Override\n    public List<Map<String, Integer>> find(String name) throws IOException {\n        return other(name);\n    }\n\n    Shop() { super(); }\n    interface Seen { void see(int x); }\n}\n",
    "4 Shop, 8 find, 12 Shop, 13 Seen",
  ],
  "a.kt": [
    "data class User(val name: String)\n\nobject Registry {\n    fun find(name: String): User? = null\n    private suspend fun <T> load(block: () -> T): T {\n        return block()\n    }\n}\n\nfun String.shout() = uppercase()\n",
    "1 User, 3 Registry, 4 find, 5 load, 10 shout",
  ],
  "a.cs": [
    'namespace Shop;\n\npublic sealed class Cart : ICart\n{\n    public int Count { get; set; }\n\n    [HttpGet("x")]\n    public async Task<IActionResult> Get(int id)\n    {\n        await Load(id);\n    }\n\n    private int Twice(int x) => x * 2;\n}\n',
    "1 Shop, 3 Cart, 5 Count, 8 Get, 13 Twice",
  ],
  "a.c": [
    '#include <stdio.h>\n#define MAX(a, b) ((a) > (b) ? (a) : (b))\n\nstruct point { int x; };\nstruct point origin;\n\nstatic int\nadd(int a, int b)\n{\n    return a + b;\n}\n\nint main(int argc, char **argv) {\n    printf("%d", add(1, 2));\n    if (argc) { return 1; }\n}\n',
    "2 MAX, 4 point, 8 add, 13 main",
  ],
  "a.cpp": [
    "namespace shop {\ntemplate <typename T>\nclass Box : public Base {\n public:\n  explicit Box(T value) : value_(value) {}\n  ~Box() {}\n  virtual T get() const { return value_; }\n};\n}\n\nvoid shop::run(int n) {\n}\n",
    "1 shop, 3 Box, 5 Box, 6 ~Box, 7 get, 11 shop::run",
  ],
  "a.rb": [
    "module Shop\n  class Cart < Base\n    LIMIT = 3\n    def add(item)\n      items << item if item\n    end\n\n    def self.empty? = true\n  end\nend\n",
    "1 Shop, 2 Cart, 4 add, 8 empty?",
  ],
  "a.php": [
    "<html><p>function no() {}</p>\n<?php\nfinal class Cart extends Base {\n    const LIMIT = 3;\n    public function add(int $x): static { return $this; }\n    public static function make() {}\n}\nfunction helper(array $x = []) {}\n?>\n<b>function no2() {}</b>\n",
    "3 Cart, 4 LIMIT, 5 add, 6 make, 8 helper",
  ],
  "a.swift": [
    "public struct Point: Codable {\n    init(x: Int) {}\n    func moved(by x: Int) -> Point { self }\n}\n\nextension Point {\n    static func zero() -> Point { Point(x: 0) }\n}\n",
    "1 Point, 2 init, 3 moved, 6 Point, 7 zero",
  ],
  "a.sh": [
    '#!/bin/bash\nusage() {\n  echo "use: $#"\n}\nfunction deploy {\n  usage\n}\n',
    "2 usage, 5 deploy",
  ],
  "a.sql": [
    "-- CREATE TABLE no (id int);\nCREATE TABLE IF NOT EXISTS users (\n  id int\n);\ncreate unique index by_name on users(name);\nCREATE OR REPLACE FUNCTION total() RETURNS int AS $$ SELECT 1 $$;\n",
    "2 users, 5 by_name, 6 total",
  ],
  "a.lua": [
    "local function helper(x)\n  return x\nend\n--[[ function no() end ]]\nM.start = function() end\nfunction M:stop() end\n",
    "1 helper, 5 M.start, 6 M:stop",
  ],
  "a.scala": [
    "object Main extends App {\n  case class Item(name: String)\n  def total(items: List[Item]): Int = {\n    items.size\n  }\n}\ntrait Shape\n",
    "1 Main, 2 Item, 3 total, 7 Shape",
  ],
  "a.ex": [
    'defmodule Shop.Cart do\n  @doc "def no"\n  def add(cart, item) do\n    [item | cart]\n  end\n\n  defp empty?(cart), do: cart == []\nend\n',
    "1 Shop.Cart, 3 add, 7 empty?",
  ],
  "a.sol": [
    "contract Bank is Ownable {\n  event Paid(address who);\n  modifier onlyOwner() { _; }\n  constructor() {}\n  function pay(address to) external payable {}\n}\n",
    "1 Bank, 2 Paid, 3 onlyOwner, 4 constructor, 5 pay",
  ],
  "a.proto": [
    "message Item { string name = 1; }\nservice Shop {\n  rpc Buy (Item) returns (Item);\n}\n",
    "1 Item, 2 Shop, 3 Buy",
  ],
  "a.tf": [
    'resource "aws_s3_bucket" "logs" {\n  bucket = "x"\n}\nvariable "region" {}\n',
    "1 aws_s3_bucket.logs, 4 variable.region",
  ],
  "a.md": ["# Title\n\n```sh\n# not a heading\n```\n\n## Part\n", "1 Title, 7 Part"],
};

test("the definitions of every language are found, and those in comments and texts are not", () => {
  for (const [name, [text, expected]] of Object.entries(SAMPLES)) {
    const language = languageOf(name);
    const marks = marksOf(text, language);
    const lineOf = (at) => text.slice(0, at).split("\n").length;
    const plain = ["a.sql", "a.tf", "a.md"].includes(name) ? hide(text, marks) : hide(text, marks, true);
    const isInner = (item) => item.up && ["function", "method"].includes(item.up.kind);
    const found = definitionsOf(plain, language, undefined, name)
      .filter((item) => item.name && !isInner(item) && item.name !== "find" + "-")
      .map((item) => `${lineOf(item.start)} ${item.name}`);
    assert.deepEqual(found.join(", "), expected, name);
  }
});

test("an outline shows signatures with lines, and a folder in short form", async (t) => {
  const { use } = await bench(t, {
    "src/shop.ts": SAMPLES["a.ts"][0],
    "src/tool.py": SAMPLES["a.py"][0],
    "test/shop.test.ts": "test('x', () => {});\nfunction help() {}\n",
    "logo.png": Buffer.from([0x89, 0x50, 0, 1]),
  });
  const file = await use("outline_code", { path: "src/shop.ts" });
  assert.match(file, /^src\/shop\.ts \(TypeScript, 11 lines\)/);
  assert.match(file, / {4}4 abstract class Repo<T>\n {4}6 {3}async save\(item: T\): Promise</);
  const folder = await use("outline_code");
  assert.match(folder, /3 source files, 28 lines/);
  assert.match(folder, /src\/tool\.py \(15\): Shop:4, main:15\n.*src\/shop|src\/shop\.ts \(11\): User:1/s);
  assert.ok(folder.indexOf("test/shop.test.ts") > folder.indexOf("src/tool.py"), "tests come last");
  assert.match(await use("outline_code", { path: "logo.png" }), /is not source code/);
  await assert.rejects(use("outline_code", { path: "../" }), /outside the project folder/);
  await assert.rejects(use("outline_code", { path: "missing.ts" }), /no folder "missing\.ts"/);
});

test("a large folder is summed up instead of cut off", async (t) => {
  const { use } = await bench(
    t,
    Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [
        `part${i % 8}/deep/file${i}.js`,
        Array.from({ length: 30 }, (_, n) => `export function name_${i}_${n}() {}`).join("\n"),
      ]),
    ),
  );
  const answer = await use("outline_code");
  assert.ok(answer.length < 16_000);
  assert.match(answer, /Too much for one answer/);
  assert.match(answer, /part3\/deep\/: 50 files, 1,500 lines, 1500 definitions/);
});

// ------------------------------------------------------------- symbols

test("a name is found where it is defined, then where it is used", async (t) => {
  const { use } = await bench(t, {
    "src/config.js":
      "// parseConfig reads the file\nexport function parseConfig(text) {\n  return JSON.parse(text);\n}\nexport const parseConfigFast = 1;\n",
    "src/app.js":
      'import { parseConfig } from "./config.js";\nconst config = parseConfig(raw);\nlog("parseConfig failed");\n',
    "test/config.test.js": 'parseConfig("{}");\n',
    "src/server.py":
      "class Server:\n    def start(self):\n        pass\n\nclass Worker:\n    def start(self):\n        pass\n",
  });
  const answer = await use("find_symbol", { name: "parseConfig" });
  assert.match(answer, /^parseConfig: 1 definition, 4 uses in 2 files, 1 mentions in comments\./);
  assert.match(answer, /Defined:\nsrc\/config\.js:2 {2}export function parseConfig/);
  assert.match(
    answer,
    /src\/app\.js\n {2}1: import.*\n {2}2: const config = parseConfig\(raw\);\n {2}3: log/,
  );
  assert.ok(answer.indexOf("test/config.test.js [test]") > answer.indexOf("src/app.js"));
  assert.ok(!answer.includes("parseConfigFast"));
  assert.match(
    await use("find_symbol", { name: "Server.start" }),
    /1 definition.*\n\nDefined:\nsrc\/server\.py:2/s,
  );
  assert.match(await use("find_symbol", { name: "config" }), /Defined:\nsrc\/app\.js:2 {2}const config/);
  assert.ok(!(await use("find_symbol", { name: "parseConfig", kind: "definition" })).includes("Used:"));
  assert.match(await use("find_symbol", { name: "nowhere" }), /"nowhere" is not in this folder/);
  await assert.rejects(use("find_symbol", { name: "a; rm -rf" }), /is not a name/);
});

test("calls are followed in both directions", async (t) => {
  const { use } = await bench(t, {
    "src/a.js":
      'import { load } from "./b.js";\nexport function start() {\n  return load("x");\n}\nstart();\n',
    "src/b.js":
      "export function load(name) {\n  // save(name) is not called\n  return parse(read(name));\n}\nfunction parse(text) { return JSON.parse(text); }\nconst read = (name) => fs.readFileSync(name);\nlist.map(load);\n",
    "src/c.py": "def load(): pass\ndef other():\n    load()\n",
    "dist/b.js":
      "export function load(name) { return parse(name); }\nfunction parse(text) {}\nfunction built() { load(1); }\n",
  });
  const answer = await use("trace_calls", { name: "load", depth: 2 });
  assert.match(answer, /load {2}src\/b\.js:1/);
  assert.match(
    answer,
    /Called by:\n(?:.*\n)*? {2}start {2}src\/a\.js:3\n {4}\(outside any function\) {2}src\/a\.js:5/,
  );
  assert.match(answer, /src\/b\.js:7 \(passed on\)/);
  assert.match(answer, /Calls:\n {2}parse {2}src\/b\.js:5\n {2}read {2}src\/b\.js:6/);
  assert.ok(!/save|dist/.test(answer), "comments and built copies do not count");
  assert.match(await use("trace_calls", { name: "built" }), /built {2}dist\/b\.js:3/);
  assert.match(await use("trace_calls", { name: "nothing" }), /No function called nothing is defined here/);
});

// -------------------------------------------------------------- routes

/**
 * Framework -> its files, and the expected routes with their check: "-" for none, "open" for
 * open on purpose.
 */
const ROUTES = {
  Express: [
    {
      "app.js": `const express = require("express");
const app = express();
app.set("view engine", "ejs");
app.get("env");
app.get("/", (req, res) => res.send("hi"));
app.post("/login", passport.authenticate("local"), (req, res) => res.redirect("/"));
app.get("/orders/:id", requireAuth, orders.show);
app.delete("/orders/:id", async (req, res) => { await db.remove(req.params.id); res.end(); });
app.use("/admin", requireAdmin, adminRouter);
app.route("/books").get(listBooks).post(isLoggedIn, addBook);
axios.get("/api/remote", { params: {} });
// app.get("/old", old);
app.use(requireUser);
app.put("/profile", saveProfile);
`,
    },
    [
      ["GET /", "-"],
      ["POST /login", "passport.authenticate"],
      ["GET /orders/:id", "requireAuth"],
      ["DELETE /orders/:id", "-"],
      ["MOUNT /admin", "requireAdmin"],
      ["GET /books", "-"],
      ["POST /books", "isLoggedIn"],
      ["PUT /profile", "requireUser"],
    ],
  ],
  Fastify: [
    {
      "server.ts": `import Fastify from "fastify";
const fastify = Fastify();
fastify.get<{ Params: P }>("/items/:id", { preHandler: [fastify.authenticate] }, async (request) => {});
fastify.route({ method: ["GET", "HEAD"], url: "/files/*", handler: serve });
fastify.route({ method: "POST", url: "/upload", onRequest: checkApiKey, handler: upload });
`,
    },
    [
      ["GET /items/:id", "fastify.authenticate"],
      ["GET,HEAD /files/*", "-"],
      ["POST /upload", "checkApiKey"],
    ],
  ],
  Hono: [
    {
      "index.ts": `import { Hono } from "hono";
const app = new Hono();
app.use("/api/*", bearerAuth({ token }));
app.get("/api/me", (c) => c.json(c.get("user")));
app.post("/feedback", (c) => c.text("ok"));
`,
    },
    [
      ["MOUNT /api/*", "bearerAuth"],
      ["GET /api/me", "bearerAuth"],
      ["POST /feedback", "-"],
    ],
  ],
  NestJS: [
    {
      "users.controller.ts": `import { Controller, Get, Post, UseGuards } from "@nestjs/common";
@Controller("users")
@UseGuards(JwtAuthGuard)
export class UsersController {
  @Get(":id")
  findOne(@Param("id") id: string) { return this.users.find(id); }
  @Public()
  @Post()
  create(@Body() dto: CreateDto) { return this.users.create(dto); }
}
@Controller("cats")
export class CatsController {
  @Get()
  all() { return []; }
  @Post("feed")
  @UseGuards(RolesGuard)
  feed() {}
}
`,
    },
    [
      ["GET /users/:id", "UseGuards"],
      ["POST /users", "open"],
      ["GET /cats", "-"],
      ["POST /cats/feed", "UseGuards"],
    ],
  ],
  "Next.js": [
    {
      "app/api/(shop)/orders/[id]/route.ts": `export async function GET(req, { params }) { return Response.json(await find(params.id)); }
export const DELETE = async (req, { params }) => {
  const session = await getServerSession();
  if (!session) return new Response("no", { status: 401 });
};
`,
      "pages/api/users/index.ts": `export default async function handler(req, res) {
  if (req.method === "POST") return res.json(await create(req.body));
  res.json([]);
}
`,
      "actions.ts": `"use server";
export async function deletePost(id) { await db.post.delete({ where: { id } }); }
export async function rename(id, name) { const user = await requireUser(); }
`,
    },
    [
      ["GET /api/orders/:id", "-"],
      ["DELETE /api/orders/:id", "getServerSession"],
      ["POST /api/users", "-"],
      ["ACTION deletePost", "-"],
      ["ACTION rename", "requireUser"],
    ],
  ],
  Remix: [
    {
      "app/routes/users.$id.edit.tsx": `export async function loader({ params }) { return find(params.id); }
export async function action({ request }) { await authenticator.isAuthenticated(request); }
export default function Edit() { return null; }
`,
    },
    [
      ["GET /users/:id/edit", "-"],
      ["POST /users/:id/edit", "isAuthenticated"],
    ],
  ],
  SvelteKit: [
    {
      "src/routes/api/notes/[slug]/+server.ts": `export const GET = async ({ params, locals }) => { if (!locals.user) throw error(401); return json({}); };
export async function PUT({ params, request }) { return json(await save(params.slug, await request.json())); }
`,
    },
    [
      ["GET /api/notes/:slug", "locals.user"],
      ["PUT /api/notes/:slug", "-"],
    ],
  ],
  Nuxt: [
    {
      "server/api/cart/[id].delete.ts": `export default defineEventHandler(async (event) => remove(event.context.params.id));
`,
    },
    [["DELETE /api/cart/:id", "-"]],
  ],
  tRPC: [
    {
      "router.ts": `export const appRouter = router({
  hello: publicProcedure.input(z.string()).query(({ input }) => input),
  remove: protectedProcedure.input(z.number()).mutation(({ input }) => drop(input)),
});
`,
    },
    [
      ["QUERY hello", "open"],
      ["MUTATION remove", "protectedProcedure"],
    ],
  ],
  "GraphQL resolvers": [
    {
      "resolvers.js": `export const resolvers = {
  Query: { users: () => all(), me: (_, args, context) => { if (!context.user) throw new Error("Unauthorized"); return context.user; } },
  Mutation: { async deleteUser(_, { id }) { return drop(id); } },
};
`,
    },
    [
      ["QUERY users", "-"],
      ["QUERY me", "context.user"],
      ["MUTATION deleteUser", "-"],
    ],
  ],
  Flask: [
    {
      "app.py": `from flask import Flask, Blueprint, request
app = Flask(__name__)
bp = Blueprint("admin", __name__, url_prefix="/admin")

@bp.before_request
@login_required
def check(): pass

@app.route("/")
def home():
    return "hi"

@app.route("/notes/<int:id>", methods=["GET", "DELETE"])
@login_required
def note(id):
    return get(id)

@app.post("/import")
def bring():
    return save(request.data)

@bp.route("/users")
def users():
    return all()
`,
    },
    [
      ["GET /", "-"],
      ["GET,DELETE /notes/<int:id>", "@login_required"],
      ["POST /import", "-"],
      ["GET /admin/users", "@login_required"],
    ],
  ],
  FastAPI: [
    {
      "main.py": `from fastapi import FastAPI, APIRouter, Depends
app = FastAPI()
router = APIRouter(prefix="/items", dependencies=[Depends(verify_token)])

@app.get("/health")
async def health(): return {}

@app.get("/me")
async def me(user: User = Depends(get_current_user)): return user

@router.delete("/{item_id}")
async def drop(item_id: int): ...

@app.put("/settings")
async def settings(body: Settings): return body
`,
    },
    [
      ["GET /health", "-"],
      ["GET /me", "get_current_user"],
      ["DELETE /items/{item_id}", "verify_token"],
      ["PUT /settings", "-"],
    ],
  ],
  Django: [
    {
      "shop/urls.py": `from django.urls import path, include
urlpatterns = [
    path("orders/<int:pk>/", views.order_detail),
    path("reports/", login_required(views.reports)),
    path("cart/", CartView.as_view()),
    path("staff/", StaffView.as_view()),
    path("api/", include("api.urls")),
]
`,
      "shop/views.py": `@login_required
def order_detail(request, pk):
    return render(request, "order.html")

class CartView(View):
    def get(self, request):
        return render(request, "cart.html")

class StaffView(LoginRequiredMixin, View):
    pass
`,
    },
    [
      ["ANY /orders/<int:pk>", "@login_required"],
      ["ANY /reports", "login_required"],
      ["ANY /cart", "-"],
      ["ANY /staff", "LoginRequiredMixin"],
      ["MOUNT /api", "-"],
    ],
  ],
  Spring: [
    {
      "UserController.java": `package shop;
@RestController
@RequestMapping("/api/users")
public class UserController {
    @GetMapping("/{id}")
    public User one(@PathVariable Long id) { return repo.findById(id); }

    @PreAuthorize("hasRole('ADMIN')")
    @DeleteMapping("/{id}")
    public void remove(@PathVariable Long id) { repo.deleteById(id); }

    @RequestMapping(value = "/search", method = RequestMethod.POST, produces = "application/json")
    public List<User> search(@RequestBody Query q) { return repo.find(q); }
}
`,
    },
    [
      ["GET /api/users/{id}", "-"],
      ["DELETE /api/users/{id}", "@PreAuthorize"],
      ["POST /api/users/search", "-"],
    ],
  ],
  "JAX-RS": [
    {
      "Books.java": `import javax.ws.rs.*;
@Path("/books")
public class Books {
    @GET
    @Path("/{id}")
    public Book one(@PathParam("id") int id) { return null; }
    @POST
    @RolesAllowed("admin")
    public void add(Book b) { }
}
`,
    },
    [
      ["GET /books/{id}", "-"],
      ["POST /books", "@RolesAllowed"],
    ],
  ],
  Ktor: [
    {
      "Routes.kt": `import io.ktor.server.routing.*
fun Application.routes() {
    routing {
        get("/ping") { call.respondText("pong") }
        authenticate("jwt") {
            route("/admin") {
                post("/users") { create(call.receive()) }
            }
        }
    }
}
`,
    },
    [
      ["GET /ping", "-"],
      ["POST /admin/users", "authenticate"],
    ],
  ],
  "ASP.NET": [
    {
      "Orders.cs": `[ApiController]
[Route("api/[controller]")]
[Authorize]
public class OrdersController : ControllerBase
{
    [HttpGet("{id}")]
    public IActionResult Get(int id) { return Ok(); }
    [AllowAnonymous]
    [HttpPost]
    public IActionResult Create([FromBody] Order o) { return Ok(); }
}
`,
      "Program.cs": `var app = builder.Build();
app.MapGet("/version", () => "1");
app.MapPost("/jobs", (Job j) => Run(j)).RequireAuthorization("admin");
var g = app.MapGroup("/v1").RequireAuthorization();
g.MapDelete("/items/{id}", (int id) => Drop(id));
`,
    },
    [
      ["GET /api/orders/{id}", "Authorize"],
      ["POST /api/orders", "open"],
      ["GET /version", "-"],
      ["POST /jobs", "RequireAuthorization"],
      ["DELETE /v1/items/{id}", "RequireAuthorization"],
    ],
  ],
  Laravel: [
    {
      "routes/web.php":
        "<?php\nuse App\\Http\\Controllers\\PostController;\nRoute::get('/', function () { return view('welcome'); });\nRoute::get('/posts/{post}', [PostController::class, 'show']);\nRoute::post('/posts', [PostController::class, 'store'])->middleware('auth');\nRoute::middleware(['auth', 'verified'])->prefix('admin')->group(function () {\n    Route::delete('/users/{user}', [AdminController::class, 'destroy']);\n});\nRoute::resource('photos', PhotoController::class);\n",
      "app/Http/Controllers/PhotoController.php":
        "<?php\nclass PhotoController extends Controller {\n    public function __construct() { $this->middleware('auth'); }\n    public function index() { return Photo::all(); }\n}\n",
    },
    [
      ["GET /", "-"],
      ["GET /posts/{post}", "-"],
      ["POST /posts", "auth"],
      ["DELETE /admin/users/{user}", "auth"],
      ["CRUD /photos", "auth"],
    ],
  ],
  Symfony: [
    {
      "src/Controller/BlogController.php":
        "<?php\n#[Route('/blog')]\nclass BlogController extends AbstractController\n{\n    #[Route('/{slug}', name: 'show', methods: ['GET'])]\n    public function show(string $slug): Response { return $this->render('x'); }\n\n    #[Route('/{id}/delete', methods: ['POST'])]\n    #[IsGranted('ROLE_ADMIN')]\n    public function delete(int $id): Response { }\n}\n",
    },
    [
      ["GET /blog/{slug}", "-"],
      ["POST /blog/{id}/delete", "ROLE_ADMIN"],
    ],
  ],
  WordPress: [
    {
      "plugin.php": `<?php
add_action('wp_ajax_save_thing', 'save_thing');
add_action('wp_ajax_nopriv_get_thing', 'get_thing');
register_rest_route('shop/v1', '/orders', array('methods' => 'POST', 'callback' => 'make', 'permission_callback' => '__return_true'));
register_rest_route('shop/v1', '/admin', ['methods' => 'GET', 'callback' => 'x', 'permission_callback' => 'can_manage']);
`,
    },
    [
      ["AJAX save_thing", "signed-in"],
      ["AJAX get_thing", "open"],
      ["POST /wp-json/shop/v1/orders", "open"],
      ["GET /wp-json/shop/v1/admin", "permission_callback"],
    ],
  ],
  Rails: [
    {
      "config/routes.rb": `Rails.application.routes.draw do
  root "home#index"
  resources :articles, only: [:index, :show]
  namespace :admin do
    resources :users
    post "purge", to: "tools#purge"
  end
  authenticate :user do
    get "/account", to: "accounts#show"
  end
end
`,
      "app/controllers/articles_controller.rb": `class ArticlesController < ApplicationController
  before_action :authenticate_user!, except: [:index]
  def show; end
end
`,
    },
    [
      ["GET /", "-"],
      ["CRUD /articles (index show)", "authenticate_user"],
      ["CRUD /admin/users (index show new create edit update destroy)", "-"],
      ["POST /admin/purge", "-"],
      ["GET /account", "authenticate"],
    ],
  ],
  Sinatra: [
    {
      "app.rb": `require "sinatra"
get "/hello/:name" do
  "Hi"
end
post "/admin/reset" do
  halt 401 unless admin?
  reset!
end
`,
    },
    [
      ["GET /hello/:name", "-"],
      ["POST /admin/reset", "401"],
    ],
  ],
  Gin: [
    {
      "main.go": `package main
import "github.com/gin-gonic/gin"
func main() {
	r := gin.Default()
	r.GET("/ping", ping)
	r.POST("/login", login)
	admin := r.Group("/admin", AuthRequired())
	admin.DELETE("/users/:id", dropUser)
	v1 := r.Group("/v1")
	v1.Use(jwtMiddleware())
	v1.PUT("/things/:id", func(c *gin.Context) { c.JSON(200, nil) })
}
`,
    },
    [
      ["GET /ping", "-"],
      ["POST /login", "-"],
      ["DELETE /admin/users/:id", "AuthRequired"],
      ["PUT /v1/things/:id", "jwtMiddleware"],
    ],
  ],
  chi: [
    {
      "routes.go": `package main
import "github.com/go-chi/chi/v5"
func routes(r chi.Router) {
	r.Get("/", home)
	r.Route("/articles", func(r chi.Router) {
		r.With(paginate).Get("/", list)
		r.Group(func(r chi.Router) {
			r.Use(RequireUser)
			r.Post("/", create)
		})
		r.Put("/{id}", update)
	})
}
`,
    },
    [
      ["GET /", "-"],
      ["GET /articles", "-"],
      ["POST /articles", "RequireUser"],
      ["PUT /articles/{id}", "-"],
    ],
  ],
  "net/http": [
    {
      "main.go": `package main
import "net/http"
func main() {
	http.HandleFunc("/export", export)
	mux.HandleFunc("DELETE /files/{name}", drop)
	mux.Handle("/private", requireLogin(http.HandlerFunc(private)))
	resp, _ := http.Get("https://example.com/x")
}
`,
    },
    [
      ["ANY /export", "-"],
      ["DELETE /files/{name}", "-"],
      ["ANY /private", "requireLogin"],
    ],
  ],
  Axum: [
    {
      "main.rs": `use axum::{routing::{get, post}, Router};
fn app() -> Router {
    Router::new()
        .route("/notes/{id}", get(read_note).delete(drop_note))
        .route("/me", get(me))
        .merge(Router::new().route("/admin", post(admin)).route_layer(middleware::from_fn(require_auth)))
}
async fn me(user: AuthUser) -> String { user.name }
`,
    },
    [
      ["GET /notes/{id}", "-"],
      ["DELETE /notes/{id}", "-"],
      ["GET /me", "AuthUser"],
      ["POST /admin", "require_auth"],
    ],
  ],
  Actix: [
    {
      "main.rs": `use actix_web::{get, post, web};
#[get("/hello/{name}")]
async fn hello(name: web::Path<String>) -> String { String::new() }
#[post("/orders")]
async fn order(user: Identity, body: web::Json<Order>) -> String { String::new() }
`,
    },
    [
      ["GET /hello/{name}", "-"],
      ["POST /orders", "Identity"],
    ],
  ],
  Phoenix: [
    {
      "lib/web/router.ex": `defmodule Web.Router do
  use Web, :router
  scope "/", Web do
    pipe_through :browser
    get "/", PageController, :home
  end
  scope "/admin", Web do
    pipe_through [:browser, :require_authenticated_user]
    resources "/users", UserController
    live "/stats", StatsLive
  end
end
`,
    },
    [
      ["GET /", "-"],
      ["CRUD /admin/users", "require_authenticated_user"],
      ["LIVE /admin/stats", "require_authenticated_user"],
    ],
  ],
  gRPC: [
    {
      "shop.proto": `syntax = "proto3";
service Shop {
  rpc Buy (BuyRequest) returns (BuyReply);
}
`,
    },
    [["RPC Shop/Buy", "-"]],
  ],
  "GraphQL schema": [
    {
      "schema.graphql": `type Query {
  user(id: ID!): User
  secrets: [String] @auth(requires: ADMIN)
}
`,
    },
    [
      ["QUERY user", "-"],
      ["QUERY secrets", "@auth"],
    ],
  ],
};

test("the routes of every framework are found, with the login check beside them", async (t) => {
  for (const [framework, [files, expected]] of Object.entries(ROUTES)) {
    const { use } = await bench(t, files);
    const answer = await use("map_routes");
    const rows = answer.split("\n").filter((row) => /^[A-Z,]{3,20} +\S.* {2}\S+:\d+/.test(row));
    for (const [route, check] of expected) {
      const row = rows.find((one) => one.replace(/ +/g, " ").startsWith(`${route} `));
      assert.ok(row, `${framework}: ${route} is missing in\n${answer}`);
      const shown = row.match(/\[(.*)\]$/)?.[1];
      if (check === "-") assert.equal(shown, undefined, `${framework}: ${row}`);
      else if (check === "open") assert.match(shown ?? "", /open on purpose/, `${framework}: ${row}`);
      else assert.ok(shown?.includes(check), `${framework}: ${row} should show ${check}`);
    }
    assert.equal(rows.length, expected.length, `${framework}:\n${answer}`);
  }
});

test("routes without a check come first, and tests are left out", async (t) => {
  const { use } = await bench(t, {
    "app.js":
      'const app = require("express")();\napp.get("/news", news);\napp.delete("/users/:id", drop);\napp.get("/health", ok);\napp.get("/me", requireAuth, me);\n',
    "app.test.js": 'const app = require("express")();\napp.get("/fake", fake);\n',
    "dist/app.js": 'const app = require("express")();\napp.get("/news", news);\n',
  });
  const answer = await use("map_routes");
  assert.match(
    answer,
    /^4 routes in 1 file \(express 4\)\. 2 without a visible login or role check: leads to look at, not findings/,
  );
  assert.match(
    answer,
    /No check seen.*\nDELETE \/users\/:id.*\nGET {4}\/news.*\n\nOpen to everybody by nature:\nGET {4}\/health.*\n\nWith a check:\nGET {4}\/me .*\[requireAuth\]/,
  );
  assert.match(answer, /Left out: 2 routes in test, built and foreign files/);
  assert.match(await use("map_routes", { path: "dist" }), /^1 route in 1 file/);
  assert.match(await use("map_routes", { path: "app.test.js" }), /No routes found, except 1 in tests/);
});

// --------------------------------------------------------------- facts

test("the name of a file tells whether it is a test, an example, foreign or generated", () => {
  const places = {
    "": [
      "main.go",
      "build.gradle",
      "src/app.gd",
      "src/latest/a.js",
      "contest/a.js",
      "src/testing.rs",
      "app/build.rs",
      "src/designer/a.ts",
    ],
    generated: [
      "api.pb.go",
      "a.min.js",
      "a.g.dart",
      "Form.designer.cs",
      "dist/a.js",
      "src/ui.snap",
      "user_pb2.py",
    ],
    test: ["tests/a.py", "src/a.test.ts", "a_test.go", "UserTest.java", "spec/a_spec.rb"],
    example: ["examples/a.rs", "docs/a.js"],
    vendored: ["vendor/a.php", "public/js/jquery-3.1.js"],
  };
  for (const [place, names] of Object.entries(places))
    for (const name of names) assert.equal(placeOf(name), place, name);
});

test("one look tells what a project is made of", async (t) => {
  const { use } = await bench(t, {
    "README.md":
      "<p align=center><img src=x></p>\n\n# Shop\n\nA small shop that sells tea to people who like it very much.\n",
    "package.json": JSON.stringify({
      scripts: { test: "vitest", dev: "next dev", build: "next build" },
      dependencies: { next: "^15.1.0", pg: "8.11.0" },
      devDependencies: { vitest: "1.0.0" },
      engines: { node: ">=20" },
    }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "src/index.ts": "export const a = 1;\n".repeat(50),
    "api/main.py": "print(1)\n",
    "api/pyproject.toml": '[project]\nname = "api"\ndependencies = ["fastapi>=0.110", "sqlalchemy==2.0.1"]\n',
    "test/a.test.ts": "x\n",
    ".github/workflows/ci.yml": "on: push\n",
    "compose.yaml": "services:\n  web:\n    build: .\n  db:\n    image: postgres:16\n",
    Dockerfile: "FROM node:22\n",
    "AGENTS.md": "Be nice.\n",
    ".env.example": "DATABASE_URL=x\nSECRET_KEY=\n",
    Makefile: "deploy: build\n\t./deploy.sh\nCC := gcc\n",
    LICENSE: "MIT License\n",
  });
  const facts = await use("project_facts");
  for (const line of [
    /^14 files, .*52 lines of code/,
    /The readme says: "A small shop that sells tea/,
    /Languages: TypeScript 51 \(98%\), Python 1/,
    /Built with: Next\.js 15\.1\.0, FastAPI 0\.110/,
    /Database: PostgreSQL \(pg 8\.11\.0\), SQLAlchemy 2\.0\.1/,
    /Tests with: Vitest 1\.0\.0/,
    /Package managers: pnpm/,
    /Runtime versions: Node >=20/,
    /pnpm run: dev \(next dev\), build \(next build\), test \(vitest\)/,
    /make: deploy/,
    /Entry points: .*src\/index\.ts/,
    /CI: GitHub Actions \(ci\.yml\)/,
    /Dockerfile \(Dockerfile\); Compose \(compose\.yaml\)/,
    /Compose services: web, db/,
    /Settings it reads: DATABASE_URL, SECRET_KEY/,
    /Instructions for agents: AGENTS\.md/,
    /License: MIT/,
  ])
    assert.match(facts, line);
  assert.match(await use("project_facts", { path: "api" }), /^2 files[\s\S]*Built with: FastAPI/);
});

// ------------------------------------------------------------- hostile

test("files made to be slow or broken do no harm", async (t) => {
  const long = 300_000;
  const { use } = await bench(t, {
    "quotes.js": '"'.repeat(long) + "`${".repeat(5000) + "=/[".repeat(20_000),
    "quotes.rb": '"#{'.repeat(long / 3) + "%w(".repeat(9000),
    "here.sh": "<<EOF\n".repeat(20_000),
    "raw.rs": 'r#"'.repeat(long / 3) + "'a".repeat(9000),
    "deep.ts": "{([".repeat(long / 3),
    "close.go": "(".repeat(long / 2) + "}".repeat(long / 2),
    "one-line.js": `function a(){${"b(1);".repeat(100_000)}}`,
    "comment.c": "/*".repeat(long / 2),
    "page.php": "<?php ?>".repeat(20_000),
    "cut.py": 'def f(:\n    """never closed\n' + "    x\n".repeat(20_000),
    "routes.js": 'app.get("/' + 'a").use('.repeat(20_000),
    "urls.py": 'path("x", '.repeat(20_000),
    "zero.js": Buffer.from([0, 1, 2, 3]),
    "wide.js": Buffer.from("\ufefffunction wide() {}", "utf16le"),
    "package.json": '{"scripts": {"__proto__": {"a": 1}, "x": ' + "[".repeat(9000),
    "pyproject.toml": "a = [".repeat(9000),
    "compose.yaml":
      "- ".repeat(9000) + "\n" + Array.from({ length: 900 }, (_, i) => `${" ".repeat(i)}a:`).join("\n"),
  });
  const before = process.cpuUsage(); // CPU time, because wall time would include other programs
  for (const [id, args] of [
    ["outline_code", {}],
    ["map_routes", {}],
    ["project_facts", {}],
    ["find_symbol", { name: "a" }],
    ["trace_calls", { name: "a" }],
  ])
    assert.ok((await use(id, args)).length > 20, id);
  assert.match(await use("outline_code", { path: "wide.js" }), /1 function wide\(\)/);
  const seconds = process.cpuUsage(before).user / 1e6;
  assert.ok(seconds < 8, `it took ${seconds} seconds of work`);
});

test("every tool finds in the practice project what it is there for", async (t) => {
  const { app, cwd } = await bench(t);
  fs.cpSync(new URL("../server/samples", import.meta.url), cwd, { recursive: true });
  for (const { id, expect, sample } of code.tools) {
    assert.ok(sample, id);
    if (expect) assert.deepEqual(await app.tools.check(id, { cwd }), { ok: true, why: undefined }, id);
  }
});

test("a router gets its address and its check from where it is mounted", async (t) => {
  const { use } = await bench(t, {
    "src/app.js": `const express = require("express");
const orders = require("./routes/orders");
const { items } = require("./routes/items.js");
const authRouter = require("./routes/auth");
const api = express.Router();
const app = express();
app.use("/api/orders", requireAuth, orders);
api.use("/items", items);
app.use("/api", api);
app.use("/account", authRouter);
app.use("/raw", require("./routes/raw"));
`,
    "src/routes/orders.js":
      'const router = require("express").Router();\nrouter.delete("/:id", (req, res) => res.json(1));\nmodule.exports = router;',
    "src/routes/items.js":
      'const express = require("express");\nconst items = express.Router();\nitems.post("/", (req, res) => res.json(1));\nmodule.exports = { items };',
    "src/routes/auth.js":
      'const router = require("express").Router();\nrouter.post("/email", (req, res) => res.json(1));\nmodule.exports = router;',
    "src/routes/raw/index.js":
      'const router = require("express").Router();\nrouter.put("/x", (req, res) => res.json(1));\nmodule.exports = router;',
    "py/app/main.py": `from fastapi import FastAPI, Depends
from .routers import items, users as people
from app.routers.admin import router as admin_router
app = FastAPI()
app.include_router(items.router, prefix="/api/things", dependencies=[Depends(get_current_user)])
app.include_router(people.router, prefix="/api/users")
app.include_router(admin_router, prefix="/inside")
`,
    "py/app/routers/items.py":
      'from fastapi import APIRouter\nrouter = APIRouter()\n@router.delete("/{item_id}")\ndef remove(item_id: int):\n    return 1\n',
    "py/app/routers/users.py":
      'from fastapi import APIRouter\nrouter = APIRouter(prefix="/v2")\n@router.post("/new")\ndef new():\n    return 1\n',
    "py/app/routers/admin.py":
      'from fastapi import APIRouter\nrouter = APIRouter()\n@router.post("/wipe")\ndef wipe():\n    return 1\n',
  });
  const answer = await use("map_routes");
  const [open, checked] = answer.split("With a check:");
  for (const path of [
    "POST   /api/items ",
    "POST   /account/email ",
    "PUT    /raw/x ",
    "POST   /api/users/v2/new ",
    "POST   /inside/wipe ",
  ])
    assert.ok(open.includes(path), `${path}\n${answer}`);
  assert.match(checked, /DELETE \/api\/orders\/:id .*\[requireAuth\]/);
  assert.match(checked, /DELETE \/api\/things\/\{item_id\} .*\[get_current_user\]/);
});
