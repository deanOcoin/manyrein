import mysql from "mysql2";

// Deliberate mistake: a password in the code.
export const db = mysql.createConnection({ host: "db.practice.example", user: "shop", password: "Kx7-practice-9fQ2vL" });
