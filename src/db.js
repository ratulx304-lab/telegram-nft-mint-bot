'use strict';
/**
 * db.js - SQLite storage for the WalletConnect session and mint schedules.
 * Uses the built-in node:sqlite module (Node 22+, no native build needed).
 * Nothing secret is ever stored here: no seed phrases, no private keys.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function openDb(dbPath) {
  const dir = path.dirname(dbPath);
  if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      topic TEXT NOT NULL,
      accounts TEXT NOT NULL,
      chains TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      contract TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      fire_at TEXT NOT NULL,
      qty INTEGER NOT NULL,
      price_wei TEXT,
      mint_fn TEXT NOT NULL,
      gas_bump_pct INTEGER NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      tx_hash TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_schedules_status_fire
      ON schedules (status, fire_at);
  `);
  return wrap(db);
}

function wrap(db) {
  const now = () => new Date().toISOString();

  return {
    raw: db,
    close: () => db.close(),

    // ---- WalletConnect session (only one wallet at a time) ----
    getSession() {
      const row = db.prepare('SELECT * FROM sessions WHERE id = 1').get();
      if (!row) return null;
      return {
        topic: row.topic,
        accounts: JSON.parse(row.accounts),
        chains: JSON.parse(row.chains),
        created_at: row.created_at,
      };
    },
    saveSession(session) {
      db.prepare(
        `INSERT INTO sessions (id, topic, accounts, chains, created_at)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           topic = excluded.topic,
           accounts = excluded.accounts,
           chains = excluded.chains,
           created_at = excluded.created_at`
      ).run(
        session.topic,
        JSON.stringify(session.accounts),
        JSON.stringify(session.chains || []),
        now()
      );
    },
    clearSession() {
      db.prepare('DELETE FROM sessions WHERE id = 1').run();
    },

    // ---- Schedules ----
    createSchedule(s) {
      const info = db
        .prepare(
          `INSERT INTO schedules
           (chat_id, user_id, contract, chain_id, fire_at, qty, price_wei,
            mint_fn, gas_bump_pct, mode, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        )
        .run(
          s.chat_id,
          s.user_id,
          s.contract,
          s.chain_id,
          s.fire_at,
          s.qty,
          s.price_wei === null || s.price_wei === undefined ? null : String(s.price_wei),
          s.mint_fn,
          s.gas_bump_pct,
          s.mode,
          now(),
          now()
        );
      return db.prepare('SELECT * FROM schedules WHERE id = ?').get(info.lastInsertRowid);
    },
    getSchedule(id) {
      return db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);
    },
    updateSchedule(id, fields) {
      const allowed = [
        'status',
        'tx_hash',
        'error',
        'price_wei',
        'fire_at',
      ];
      const sets = [];
      const values = [];
      for (const key of allowed) {
        if (fields[key] !== undefined) {
          sets.push(`${key} = ?`);
          values.push(fields[key] === null ? null : String(fields[key]));
        }
      }
      if (sets.length === 0) return;
      sets.push('updated_at = ?');
      values.push(now());
      values.push(id);
      db.prepare(`UPDATE schedules SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    },
    cancelSchedule(id, userId) {
      const row = db
        .prepare("SELECT * FROM schedules WHERE id = ? AND user_id = ? AND status = 'pending'")
        .get(id, userId);
      if (!row) return null;
      db.prepare(
        "UPDATE schedules SET status = 'cancelled', updated_at = ? WHERE id = ?"
      ).run(now(), id);
      return row;
    },
    listSchedules(userId, status) {
      if (status) {
        return db
          .prepare(
            'SELECT * FROM schedules WHERE user_id = ? AND status = ? ORDER BY fire_at ASC'
          )
          .all(userId, status);
      }
      return db
        .prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY fire_at ASC')
        .all(userId);
    },
    listRecent(userId, limit = 10) {
      return db
        .prepare(
          "SELECT * FROM schedules WHERE user_id = ? AND status != 'pending' ORDER BY updated_at DESC LIMIT ?"
        )
        .all(userId, limit);
    },
    listDueSchedules(nowIso) {
      return db
        .prepare(
          "SELECT * FROM schedules WHERE status = 'pending' AND fire_at <= ? ORDER BY fire_at ASC"
        )
        .all(nowIso);
    },
    listUpcomingSchedules(withinSeconds) {
      const until = new Date(Date.now() + withinSeconds * 1000).toISOString();
      return db
        .prepare(
          "SELECT * FROM schedules WHERE status = 'pending' AND fire_at > ? AND fire_at <= ? ORDER BY fire_at ASC"
        )
        .all(new Date().toISOString(), until);
    },
  };
}

module.exports = { openDb };
