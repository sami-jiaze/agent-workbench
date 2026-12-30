/**
 * 数据库单例。
 *
 * 两个必踩的坑（这里都处理了）：
 * 1. SQLite 默认**关闭**外键 —— 不显式 pragma，REFERENCES 只是注释，删会话不会级联删消息。
 * 2. 默认的 rollback journal 会让读阻塞写 —— 开 WAL，读写并发。
 */
import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dbPath =
  process.env.DB_PATH ??
  fileURLToPath(new URL("../../data/app.db", import.meta.url));

mkdirSync(dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);

// 开启 WAL（Write-Ahead Logging）日志模式 读写可以并发
db.pragma("journal_mode = WAL");
// 开启外键约束
db.pragma("foreign_keys = ON");

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
db.exec(schema);

/**
 * 迁移。
 * 注意：`CREATE TABLE IF NOT EXISTS` **不会**给已存在的表加列。
 * 加了新列，老库必须显式 ALTER —— 否则升级后立刻报 "no such column"。
 */
function migrate(): void {
  const columns = db.prepare(`PRAGMA table_info(llm_call)`).all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === "step")) {
    db.exec(`ALTER TABLE llm_call ADD COLUMN step INTEGER`);
  }
}

migrate();
