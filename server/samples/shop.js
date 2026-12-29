import express from "express";
import { db } from "./db.js";

const app = express();

// Deliberate mistake: what a visitor types becomes part of the statement.
app.get("/search", (request, response) => {
  db.query("SELECT * FROM goods WHERE name = '" + request.query.q + "'", (error, rows) => response.json(rows));
});

app.listen(3000);
