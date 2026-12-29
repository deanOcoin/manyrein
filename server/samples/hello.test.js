import assert from "node:assert/strict";
import test from "node:test";
import { hello } from "./hello.js";

test("everybody is greeted", () => assert.equal(hello(["Ada", "Alan"]), "Hello Ada\nHello Alan"));
